import { Router } from 'express';
import { createRateLimiter } from '../../middlewares/rateLimit.middleware.js';
import * as publicController from './public.controller.js';

const router = Router();

// GET /api/v1/public/stats — aggregate numbers for the marketing website.
router.get(
  '/stats',
  createRateLimiter({ windowMs: 60 * 1000, max: 60, message: 'Too many requests.' }),
  publicController.getStats
);

export default router;
