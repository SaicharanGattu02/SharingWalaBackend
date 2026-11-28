import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiResponse } from '../../utils/apiResponse.js';
import * as publicService from './public.service.js';

export const getStats = asyncHandler(async (req, res) => {
  const stats = await publicService.getPublicStats();
  // Let browsers / CDNs reuse it for a few minutes too.
  res.set('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
  res.status(200).json(new ApiResponse(200, stats, 'Public platform stats'));
});
