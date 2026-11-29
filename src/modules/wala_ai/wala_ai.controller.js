import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiResponse } from '../../utils/apiResponse.js';
import * as walaAiService from './wala_ai.service.js';

export const chat = asyncHandler(async (req, res) => {
  const result = await walaAiService.handleChat(req.user.id, req.body);
  res.status(200).json(new ApiResponse(200, result, 'Wala AI response'));
});

export const getHistory = asyncHandler(async (req, res) => {
  const result = await walaAiService.getHistory(req.user.id, req.query.sessionId);
  res.status(200).json(new ApiResponse(200, result, 'Wala AI history fetched'));
});

export const clearHistory = asyncHandler(async (req, res) => {
  const result = await walaAiService.clearHistory(req.user.id, req.query.sessionId);
  res.status(200).json(new ApiResponse(200, result, 'Wala AI history cleared'));
});
