import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiResponse } from '../../utils/apiResponse.js';
import * as markers from './marker.service.js';

export const getMarker = asyncHandler(async (req, res) => {
  const data = await markers.getMarker(req.query.kind);
  res.json(new ApiResponse(200, data, 'Live trip marker'));
});

export const setMarker = asyncHandler(async (req, res) => {
  await markers.setMarker(req.body);
  res.json(new ApiResponse(200, { kind: req.body.kind }, 'Live trip marker saved'));
});
