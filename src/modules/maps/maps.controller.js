import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiResponse } from '../../utils/apiResponse.js';
import * as mapsService from './maps.service.js';

export const autocomplete = asyncHandler(async (req, res) => {
  const suggestions = await mapsService.autocompletePlaces(req.body);
  res.status(200).json(new ApiResponse(200, suggestions, 'Place suggestions retrieved'));
});

export const getPlaceDetails = asyncHandler(async (req, res) => {
  const details = await mapsService.getPlaceDetails(req.query);
  res.status(200).json(new ApiResponse(200, details, 'Place details retrieved'));
});

export const reverseGeocode = asyncHandler(async (req, res) => {
  const result = await mapsService.reverseGeocode(req.query);
  res.status(200).json(new ApiResponse(200, result, 'Address retrieved'));
});

export const geocode = asyncHandler(async (req, res) => {
  const result = await mapsService.geocodeAddress(req.query);
  res.status(200).json(new ApiResponse(200, result, 'Coordinates retrieved'));
});

export const computeRoute = asyncHandler(async (req, res) => {
  const route = await mapsService.computeRoute(req.body);
  res.status(200).json(new ApiResponse(200, route, 'Route calculated'));
});

export const getRecentSearches = asyncHandler(async (req, res) => {
  const items = await mapsService.getRecentSearches(req.user.id);
  res.status(200).json(new ApiResponse(200, items, 'Recent place searches retrieved'));
});

export const saveRecentSearch = asyncHandler(async (req, res) => {
  const saved = await mapsService.saveRecentSearch(req.user.id, req.body);
  res.status(201).json(new ApiResponse(201, saved, 'Recent place search saved'));
});

export const deleteRecentSearch = asyncHandler(async (req, res) => {
  const result = await mapsService.deleteRecentSearch(req.user.id, req.params.id);
  res.status(200).json(new ApiResponse(200, result, 'Recent place search removed'));
});

export const clearRecentSearches = asyncHandler(async (req, res) => {
  const result = await mapsService.clearRecentSearches(req.user.id);
  res.status(200).json(new ApiResponse(200, result, 'Recent place searches cleared'));
});
