import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiResponse } from '../../utils/apiResponse.js';
import * as service from './festival.service.js';

export const readFestival = asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(new ApiResponse(200, await service.getFestival(), 'Festival theme'));
});

export const writeFestival = asyncHandler(async (req, res) => {
  res.json(new ApiResponse(200, await service.saveFestival(req.body), 'Festival theme saved'));
});
