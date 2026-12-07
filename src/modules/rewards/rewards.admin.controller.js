import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiResponse } from '../../utils/apiResponse.js';
import * as service from './rewards.admin.service.js';

const ip = (req) => req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress;

export const getStats = asyncHandler(async (req, res) => {
  res.status(200).json(new ApiResponse(200, await service.getRewardsStats(), 'Rewards stats retrieved'));
});

export const listRedemptions = asyncHandler(async (req, res) => {
  res.status(200).json(new ApiResponse(200, await service.listRedemptions(req.query), 'Redemptions retrieved'));
});

export const processRedemption = asyncHandler(async (req, res) => {
  const data = await service.processRedemption(req.admin.id, req.params.id, req.body, ip(req));
  res.status(200).json(new ApiResponse(200, data, data.message));
});

export const listStreaks = asyncHandler(async (req, res) => {
  res.status(200).json(new ApiResponse(200, await service.listStreaks(req.query), 'Streaks retrieved'));
});

export const listScratchCards = asyncHandler(async (req, res) => {
  res.status(200).json(new ApiResponse(200, await service.listScratchCards(req.query), 'Scratch cards retrieved'));
});

export const listTransactions = asyncHandler(async (req, res) => {
  res.status(200).json(new ApiResponse(200, await service.listTransactions(req.query), 'Transactions retrieved'));
});

export const getUserRewards = asyncHandler(async (req, res) => {
  const data = await service.getUserRewards(req.params.userId);
  res.status(200).json(new ApiResponse(200, data, 'User rewards retrieved'));
});

export const createAdjustment = asyncHandler(async (req, res) => {
  const data = await service.createAdjustment(req.admin.id, req.body, ip(req));
  res.status(201).json(new ApiResponse(201, data, data.message));
});
