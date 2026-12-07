import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiResponse } from '../../utils/apiResponse.js';
import * as rewardsService from './rewards.service.js';

export const getStreak = asyncHandler(async (req, res) => {
  const data = await rewardsService.getStreak(req.user.id);
  res.status(200).json(new ApiResponse(200, data, 'Streak retrieved'));
});

export const getWallet = asyncHandler(async (req, res) => {
  const data = await rewardsService.getWallet(req.user.id, req.query?.type);
  res.status(200).json(new ApiResponse(200, data, 'Wallet retrieved'));
});

export const scratchCard = asyncHandler(async (req, res) => {
  const data = await rewardsService.scratchCard(req.user.id, req.params.cardId);
  res.status(200).json(new ApiResponse(200, data, data.message));
});

export const redeem = asyncHandler(async (req, res) => {
  const data = await rewardsService.redeemCoins(req.user.id, req.body);
  res.status(201).json(new ApiResponse(201, data, data.message));
});
