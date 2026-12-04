import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiResponse } from '../../utils/apiResponse.js';
import * as bikersService from './bikers.service.js';

export const getBikerTrips = asyncHandler(async (req, res) => {
  const currentUserId = req.user?.id || null;
  const trips = await bikersService.getBikerTrips(req.query, currentUserId);
  res.status(200).json(new ApiResponse(200, trips, 'Biker trips retrieved'));
});

export const getBikerTripById = asyncHandler(async (req, res) => {
  const currentUserId = req.user?.id || null;
  const trip = await bikersService.getBikerTripById(req.params.id, currentUserId);
  res.status(200).json(new ApiResponse(200, trip, 'Biker trip details retrieved'));
});

export const createBikerTrip = asyncHandler(async (req, res) => {
  const trip = await bikersService.createBikerTrip(req.user.id, req.body);
  res.status(201).json(new ApiResponse(201, trip, 'Bike trip created successfully'));
});

export const updateBikerTrip = asyncHandler(async (req, res) => {
  const trip = await bikersService.updateBikerTrip(req.user.id, req.params.id, req.body);
  res.status(200).json(new ApiResponse(200, trip, 'Bike trip updated successfully'));
});

export const deleteBikerTrip = asyncHandler(async (req, res) => {
  const result = await bikersService.deleteBikerTrip(req.user.id, req.params.id);
  res.status(200).json(new ApiResponse(200, result, 'Bike trip deleted successfully'));
});

export const joinBikerTrip = asyncHandler(async (req, res) => {
  const result = await bikersService.joinBikerTrip(req.user.id, req.params.id, req.body || {});
  res.status(200).json(new ApiResponse(200, result, result.message));
});

export const cancelBikerTripRequest = asyncHandler(async (req, res) => {
  const result = await bikersService.cancelBikerTripRequest(req.user.id, req.params.id);
  res.status(200).json(new ApiResponse(200, result, result.message));
});

export const getBikerTripRequests = asyncHandler(async (req, res) => {
  const result = await bikersService.getBikerTripRequests(req.user.id, req.params.id);
  res.status(200).json(new ApiResponse(200, result, 'Join requests retrieved'));
});

export const respondToBikerTripRequest = asyncHandler(async (req, res) => {
  const action =
    req.body?.action ||
    req.body?.status ||
    (req.path.endsWith('/accept') ? 'ACCEPT' : req.path.endsWith('/reject') ? 'REJECT' : '');
  const result = await bikersService.respondToBikerTripRequest(
    req.user.id,
    req.params.id,
    req.params.requestId,
    action,
    req.body?.organizerNotes
  );
  res.status(200).json(new ApiResponse(200, result, result.message));
});
