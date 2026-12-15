import { readFestival } from '../festival/festival.controller.js';
import { getMarker } from '../vehicleMarkers/marker.controller.js';
import { markerQuery } from '../vehicleMarkers/marker.validation.js';
import { validate } from '../../middlewares/validate.middleware.js';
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

router.get('/vehicle-marker',
  createRateLimiter({ windowMs: 60000, max: 120, message: 'Too many requests.' }),
  validate(markerQuery), getMarker);

router.get('/festival',
  createRateLimiter({ windowMs: 60000, max: 120, message: 'Too many requests.' }),
  readFestival);

export default router;
